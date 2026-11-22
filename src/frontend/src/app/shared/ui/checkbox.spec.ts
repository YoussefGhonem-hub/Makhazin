import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { MkCheckbox } from './checkbox';

@Component({
  imports: [ReactiveFormsModule, MkCheckbox],
  template: `
    <mk-checkbox inputId="remember" label="Remember me" [formControl]="remember" />
    <mk-checkbox inputId="all" ariaLabel="All rows" [(value)]="all" [(indeterminate)]="some" />
  `,
})
class Host {
  readonly remember = new FormControl(false, { nonNullable: true });
  readonly all = signal(false);
  readonly some = signal(true);
}

describe('MkCheckbox', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const box = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLInputElement>(`#${id}`)!;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('is a real checkbox with a label', () => {
    expect(box('remember').type).toBe('checkbox');
    const label = (fixture.nativeElement as HTMLElement).querySelector('label[for="remember"]');
    expect(label?.textContent?.trim()).toBe('Remember me');
    expect(box('all').getAttribute('aria-label')).toBe('All rows');
  });

  it('writes the form value and reports changes (Space / click toggles natively)', () => {
    host.remember.setValue(true);
    fixture.detectChanges();
    expect(box('remember').checked).toBe(true);
    box('remember').click();
    fixture.detectChanges();
    expect(host.remember.value).toBe(false);
    expect(host.remember.dirty).toBe(true);
  });

  it('marks the form control touched on blur', () => {
    expect(host.remember.touched).toBe(false);
    box('remember').dispatchEvent(new FocusEvent('blur'));
    expect(host.remember.touched).toBe(true);
  });

  it('follows the form disabled state', () => {
    host.remember.disable();
    fixture.detectChanges();
    expect(box('remember').disabled).toBe(true);
    expect((fixture.nativeElement as HTMLElement).querySelector('mk-checkbox')!.classList).toContain('is-disabled');
  });

  it('shows the mixed state and leaves it when clicked', () => {
    expect(box('all').indeterminate).toBe(true);
    box('all').click();
    fixture.detectChanges();
    expect(host.all()).toBe(true);
    expect(host.some()).toBe(false);
    expect(box('all').indeterminate).toBe(false);
  });

  it('treats null from a form as unchecked', () => {
    host.remember.setValue(null as unknown as boolean);
    fixture.detectChanges();
    expect(box('remember').checked).toBe(false);
  });
});
