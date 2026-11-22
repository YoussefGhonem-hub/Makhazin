import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MkSwitch } from './switch';

@Component({
  imports: [ReactiveFormsModule, MkSwitch],
  template: `<mk-switch inputId="active" label="Active" [formControl]="active" />`,
})
class Host {
  readonly active = new FormControl(false, { nonNullable: true });
}

describe('MkSwitch', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const button = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('#active')!;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('is a button with role="switch", aria-checked and a label', () => {
    expect(button().getAttribute('role')).toBe('switch');
    expect(button().getAttribute('aria-checked')).toBe('false');
    expect((fixture.nativeElement as HTMLElement).querySelector('label[for="active"]')?.textContent).toBe('Active');
  });

  it('toggles on click (Space and Enter activate a button) and reports to the form', () => {
    button().click();
    fixture.detectChanges();
    expect(host.active.value).toBe(true);
    expect(button().getAttribute('aria-checked')).toBe('true');
    button().click();
    fixture.detectChanges();
    expect(host.active.value).toBe(false);
  });

  it('shows a value written by the form', () => {
    host.active.setValue(true);
    fixture.detectChanges();
    expect(button().getAttribute('aria-checked')).toBe('true');
  });

  it('marks touched on blur and follows disabled', () => {
    button().dispatchEvent(new FocusEvent('blur'));
    expect(host.active.touched).toBe(true);
    host.active.disable();
    fixture.detectChanges();
    expect(button().disabled).toBe(true);
  });
});
