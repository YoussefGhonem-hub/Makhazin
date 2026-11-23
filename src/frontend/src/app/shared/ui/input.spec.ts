import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Field } from './form/field';
import { MkInput } from './input';

@Component({
  imports: [ReactiveFormsModule, Field, MkInput],
  template: `
    <mk-field for="email" label="Email" hint="Work address" [control]="email">
      <input mkInput id="email" [formControl]="email" />
    </mk-field>
    <textarea mkInput id="notes" autosize [maxRows]="3" [formControl]="notes"></textarea>
    <input mkInput id="plain" />
  `,
})
class Host {
  readonly email = new FormControl('', { nonNullable: true, validators: [Validators.required] });
  readonly notes = new FormControl('', { nonNullable: true });
}

describe('MkInput', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const el = <T extends HTMLElement>(id: string) => (fixture.nativeElement as HTMLElement).querySelector<T>(`#${id}`)!;

  beforeEach(async () => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();
  });

  afterEach(() => fixture.destroy());

  it('has the field look', () => {
    expect(el('email').classList).toContain('mk-input');
    expect(el('notes').classList).toContain('mk-input');
    expect(el('plain').hasAttribute('aria-describedby')).toBe(false);
  });

  it('points at the hint, then at the error once it shows, and is marked invalid', () => {
    expect(el('email').getAttribute('aria-describedby')).toBe('email-hint');
    expect(el('email').hasAttribute('aria-invalid')).toBe(false);
    host.email.markAsTouched();
    host.email.updateValueAndValidity();
    fixture.detectChanges();
    expect(el('email').getAttribute('aria-describedby')).toBe('email-error');
    expect(el('email').getAttribute('aria-invalid')).toBe('true');
    expect(el('email-error').textContent?.trim()).not.toBe('');
    el<HTMLInputElement>('email').value = 'sara@example.com';
    el('email').dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(host.email.value).toBe('sara@example.com');
    expect(el('email').hasAttribute('aria-invalid')).toBe(false);
  });

  it('grows a textarea with its text up to maxRows, then scrolls', () => {
    const area = el<HTMLTextAreaElement>('notes');
    Object.defineProperty(area, 'scrollHeight', { configurable: true, get: () => 60 });
    area.dispatchEvent(new Event('input'));
    expect(area.style.blockSize).toBe('62px');
    expect(area.style.overflowY).toBe('hidden');
    Object.defineProperty(area, 'scrollHeight', { configurable: true, get: () => 400 });
    area.dispatchEvent(new Event('input'));
    // 3 rows of the 20px fallback line height, plus padding and a small allowance.
    expect(parseFloat(area.style.blockSize)).toBeLessThan(100);
    expect(area.style.overflowY).toBe('auto');
  });
});
