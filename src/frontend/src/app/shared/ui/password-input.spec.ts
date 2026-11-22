import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms';
import { Field } from './form/field';
import { MkPasswordInput } from './password-input';

@Component({
  imports: [ReactiveFormsModule, Field, MkPasswordInput],
  template: `
    <mk-field for="password" label="Password" [control]="password">
      <mk-password-input inputId="password" autocomplete="new-password" [formControl]="password" />
    </mk-field>
  `,
})
class Host {
  readonly password = new FormControl('', { nonNullable: true, validators: [Validators.required] });
}

describe('MkPasswordInput', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const input = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>('#password')!;
  const toggle = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('button')!;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('is a hidden, left-to-right password field with the given autocomplete', () => {
    expect(input().type).toBe('password');
    expect(input().getAttribute('dir')).toBe('ltr');
    expect(input().getAttribute('autocomplete')).toBe('new-password');
  });

  it('shows and hides the text with a toggle button (aria-pressed)', () => {
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    expect(toggle().getAttribute('aria-label')).toBe('auth.showPassword');
    toggle().click();
    fixture.detectChanges();
    expect(input().type).toBe('text');
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(toggle().getAttribute('aria-label')).toBe('auth.hidePassword');
  });

  it('works with forms: value both ways, touched, invalid, disabled', () => {
    input().value = 'Passw0rd!23';
    input().dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(host.password.value).toBe('Passw0rd!23');
    host.password.setValue('');
    fixture.detectChanges();
    expect(input().value).toBe('');
    input().dispatchEvent(new FocusEvent('blur'));
    fixture.detectChanges();
    expect(host.password.touched).toBe(true);
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(input().getAttribute('aria-describedby')).toBe('password-error');
    host.password.disable();
    fixture.detectChanges();
    expect(input().disabled).toBe(true);
    expect(toggle().disabled).toBe(true);
  });
});
