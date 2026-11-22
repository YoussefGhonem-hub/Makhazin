import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { PreferencesService } from '../../core/theme/preferences.service';
import { MkNumberInput } from './number-input';

@Component({
  imports: [ReactiveFormsModule, MkNumberInput],
  template: `
    <mk-number-input inputId="qty" [formControl]="qty" [min]="0" [max]="100" [step]="5" showButtons ariaLabel="Quantity" />
    <mk-number-input inputId="price" [formControl]="price" [fractionDigits]="2" [minFractionDigits]="2" suffix="EGP" />
  `,
})
class Host {
  readonly qty = new FormControl<number | null>(10);
  readonly price = new FormControl<number | null>(1250.5);
  readonly unused = signal(0);
}

describe('MkNumberInput', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  let prefs: PreferencesService;
  const input = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(`#${id}`)!;
  const type = (id: string, text: string) => {
    input(id).dispatchEvent(new FocusEvent('focus'));
    input(id).value = text;
    input(id).dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const blur = (id: string) => {
    input(id).dispatchEvent(new FocusEvent('blur'));
    fixture.detectChanges();
  };
  const key = (id: string, key: string) => {
    input(id).dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
    fixture.detectChanges();
  };

  beforeEach(() => {
    localStorage.clear();
    prefs = TestBed.inject(PreferencesService);
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('is a spinbutton with its value, range and left-to-right text', () => {
    const qty = input('qty');
    expect(qty.getAttribute('role')).toBe('spinbutton');
    expect(qty.getAttribute('aria-valuenow')).toBe('10');
    expect(qty.getAttribute('aria-valuemin')).toBe('0');
    expect(qty.getAttribute('aria-valuemax')).toBe('100');
    expect(qty.getAttribute('dir')).toBe('ltr');
    expect(qty.getAttribute('inputmode')).toBe('numeric');
    expect(input('price').getAttribute('inputmode')).toBe('decimal');
    expect(input('price').value).toBe('1,250.50');
  });

  it('steps with the arrows, Page Up / Page Down, and goes to min / max with Home / End', () => {
    key('qty', 'ArrowUp');
    expect(host.qty.value).toBe(15);
    key('qty', 'ArrowDown');
    key('qty', 'ArrowDown');
    expect(host.qty.value).toBe(5);
    key('qty', 'PageUp');
    expect(host.qty.value).toBe(55);
    key('qty', 'PageUp');
    expect(host.qty.value).toBe(100);
    key('qty', 'Home');
    expect(host.qty.value).toBe(0);
    key('qty', 'End');
    expect(host.qty.value).toBe(100);
    expect(input('qty').getAttribute('aria-valuenow')).toBe('100');
  });

  it('has step buttons that stop at the limits', () => {
    const [down, up] = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.steppers button')];
    up.click();
    fixture.detectChanges();
    expect(host.qty.value).toBe(15);
    host.qty.setValue(100);
    fixture.detectChanges();
    expect(up.disabled).toBe(true);
    expect(down.disabled).toBe(false);
  });

  it('reads Arabic-Indic digits and other decimal points, then clamps and rounds on leaving', () => {
    type('price', '١٢٫٣٤٦');
    expect(host.price.value).toBe(12.35);
    blur('price');
    expect(input('price').value).toBe('12.35');
    type('price', '7,5');
    expect(host.price.value).toBe(7.5);
    type('qty', '250');
    blur('qty');
    expect(host.qty.value).toBe(100);
    expect(host.qty.touched).toBe(true);
  });

  it('keeps the last value while the text is not a number yet, and empties to null', () => {
    type('price', '-');
    expect(host.price.value).toBe(1250.5);
    type('price', '');
    expect(host.price.value).toBeNull();
  });

  it('shows the user\'s digits', () => {
    prefs.setDigitStyle('ArabicIndic');
    fixture.detectChanges();
    expect(input('qty').value).toBe('١٠');
  });

  it('follows the form disabled state', () => {
    host.qty.disable();
    fixture.detectChanges();
    expect(input('qty').disabled).toBe(true);
    key('qty', 'ArrowUp');
    expect(host.qty.value).toBe(10);
  });

  it('parses text directly', () => {
    const component = fixture.debugElement.children[0].componentInstance as MkNumberInput;
    expect(component.parse('1,250')).toBe(1250);
    expect(component.parse('')).toBeNull();
    expect(component.parse('abc')).toBeUndefined();
  });
});
