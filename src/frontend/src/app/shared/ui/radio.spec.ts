import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { PreferencesService } from '../../core/theme/preferences.service';
import { MkRadioGroup, RadioOption } from './radio';

@Component({
  imports: [ReactiveFormsModule, MkRadioGroup],
  template: `
    <mk-radio-group id="period" ariaLabel="Period" [options]="options" [formControl]="period" [orientation]="orientation()" />
    <span id="theme-label">Theme</span>
    <mk-radio-group id="theme" appearance="segmented" ariaLabelledby="theme-label" [options]="options" [(value)]="theme" />
  `,
})
class Host {
  readonly options: RadioOption<string>[] = [
    { value: 'week', label: 'Week' },
    { value: 'month', label: 'Month' },
    { value: 'quarter', label: 'Quarter', disabled: true },
    { value: 'year', label: 'Year' },
  ];
  readonly period = new FormControl<string | null>('month');
  readonly theme = signal<string | null>(null);
  readonly orientation = signal<'horizontal' | 'vertical'>('horizontal');
}

describe('MkRadioGroup', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const group = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`#${id}`)!;
  const radios = (id: string) => [...group(id).querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  const key = (target: HTMLElement, key: string) => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    fixture.detectChanges();
  };

  function start(locale: 'ar' | 'en' = 'en'): void {
    localStorage.clear();
    TestBed.inject(PreferencesService).setLocale(locale);
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  }

  afterEach(() => fixture.destroy());

  it('is a radiogroup of radios with aria-checked and its label', () => {
    start();
    expect(group('period').getAttribute('role')).toBe('radiogroup');
    expect(group('period').getAttribute('aria-label')).toBe('Period');
    expect(group('theme').getAttribute('aria-labelledby')).toBe('theme-label');
    expect(radios('period').map((r) => r.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false', 'false']);
    expect(radios('period')[2].getAttribute('aria-disabled')).toBe('true');
    expect(group('theme').classList).toContain('mk-radio-group--segmented');
  });

  it('has one tab stop: the checked radio, else the first enabled one', () => {
    start();
    expect(radios('period').map((r) => r.tabIndex)).toEqual([-1, 0, -1, -1]);
    expect(radios('theme').map((r) => r.tabIndex)).toEqual([0, -1, -1, -1]);
  });

  it('moves and selects with the arrows, skipping disabled options and wrapping', () => {
    start();
    radios('period')[1].focus();
    key(radios('period')[1], 'ArrowRight');
    expect(host.period.value).toBe('year');
    expect(document.activeElement).toBe(radios('period')[3]);
    key(radios('period')[3], 'ArrowDown');
    expect(host.period.value).toBe('week');
    key(radios('period')[0], 'ArrowUp');
    expect(host.period.value).toBe('year');
    key(radios('period')[3], 'ArrowLeft');
    expect(host.period.value).toBe('month');
  });

  it('mirrors left and right in Arabic', () => {
    start('ar');
    radios('period')[1].focus();
    key(radios('period')[1], 'ArrowLeft');
    expect(host.period.value).toBe('year');
    key(radios('period')[3], 'ArrowRight');
    expect(host.period.value).toBe('month');
  });

  it('keeps the left / right meaning of a vertical group in Arabic', () => {
    start('ar');
    host.orientation.set('vertical');
    fixture.detectChanges();
    expect(group('period').getAttribute('aria-orientation')).toBe('vertical');
    radios('period')[1].focus();
    key(radios('period')[1], 'ArrowRight');
    expect(host.period.value).toBe('year');
  });

  it('selects with Space and with a click; disabled options are ignored', () => {
    start();
    radios('theme')[0].focus();
    key(radios('theme')[0], ' ');
    expect(host.theme()).toBe('week');
    radios('theme')[2].click();
    fixture.detectChanges();
    expect(host.theme()).toBe('week');
    radios('theme')[3].click();
    fixture.detectChanges();
    expect(host.theme()).toBe('year');
  });

  it('is touched when focus leaves the group, and follows disabled', () => {
    start();
    radios('period')[1].dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
    expect(host.period.touched).toBe(true);
    host.period.disable();
    fixture.detectChanges();
    expect(group('period').getAttribute('aria-disabled')).toBe('true');
    radios('period')[0].click();
    fixture.detectChanges();
    expect(host.period.value).toBe('month');
  });
});
