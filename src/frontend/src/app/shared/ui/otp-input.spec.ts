import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Field } from './form/field';
import { MkOtpInput } from './otp-input';

@Component({
  imports: [ReactiveFormsModule, Field, MkOtpInput],
  template: `
    <mk-field for="code" label="Code" [control]="code">
      <mk-otp-input inputId="code" [formControl]="code" [length]="6" (completed)="done.set($event)" />
    </mk-field>
  `,
})
class Host {
  readonly code = new FormControl('', { nonNullable: true });
  readonly done = signal<string | null>(null);
}

describe('MkOtpInput', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const root = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('mk-otp-input')!;
  const boxes = () => [...root().querySelectorAll<HTMLInputElement>('input')];
  const type = (index: number, text: string) => {
    boxes()[index].value = text;
    boxes()[index].dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const key = (index: number, key: string) => {
    boxes()[index].dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
    fixture.detectChanges();
  };

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('is a labelled group of one box per digit, read left to right', () => {
    expect(root().getAttribute('role')).toBe('group');
    expect(root().getAttribute('dir')).toBe('ltr');
    expect(root().getAttribute('aria-labelledby')).toBe('code-label');
    expect(boxes()).toHaveLength(6);
    expect(boxes()[0].id).toBe('code');
    expect(boxes()[0].getAttribute('autocomplete')).toBe('one-time-code');
    expect(boxes()[0].getAttribute('inputmode')).toBe('numeric');
    expect(boxes()[2].getAttribute('aria-label')).toBe('ui.otpDigit');
  });

  it('moves on as digits are typed and fires completed when full', async () => {
    type(0, '1');
    await fixture.whenStable();
    expect(host.code.value).toBe('1');
    expect(document.activeElement).toBe(boxes()[1]);
    for (const [i, d] of ['2', '3', '4', '5'].entries()) type(i + 1, d);
    expect(host.done()).toBeNull();
    type(5, '6');
    expect(host.code.value).toBe('123456');
    expect(host.done()).toBe('123456');
  });

  it('fills every box from a pasted or suggested code, Arabic-Indic digits included', () => {
    type(0, '٩٨٧٦٥٤');
    expect(host.code.value).toBe('987654');
    expect(boxes().map((b) => b.value).join('')).toBe('987654');
    const paste = new Event('paste', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'code: 11 22 33' } });
    boxes()[3].dispatchEvent(paste);
    fixture.detectChanges();
    expect(paste.defaultPrevented).toBe(true);
    expect(host.code.value).toBe('112233');
  });

  it('ignores letters', () => {
    type(0, 'a');
    expect(host.code.value).toBe('');
    expect(boxes()[0].value).toBe('');
  });

  it('goes back with Backspace on an empty box, and moves with the arrows, Home and End', async () => {
    type(0, '1');
    type(1, '2');
    boxes()[2].focus();
    key(2, 'Backspace');
    expect(host.code.value).toBe('1');
    expect(document.activeElement).toBe(boxes()[1]);
    key(1, 'ArrowLeft');
    expect(document.activeElement).toBe(boxes()[0]);
    key(0, 'ArrowRight');
    expect(document.activeElement).toBe(boxes()[1]);
    key(1, 'End');
    expect(document.activeElement).toBe(boxes()[5]);
    key(5, 'Home');
    expect(document.activeElement).toBe(boxes()[0]);
  });

  it('shows a code written by the form, is touched when focus leaves, and follows disabled', () => {
    host.code.setValue('4321');
    fixture.detectChanges();
    expect(boxes().map((b) => b.value)).toEqual(['4', '3', '2', '1', '', '']);
    boxes()[0].dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }));
    expect(host.code.touched).toBe(true);
    host.code.disable();
    fixture.detectChanges();
    expect(boxes().every((b) => b.disabled)).toBe(true);
  });
});
