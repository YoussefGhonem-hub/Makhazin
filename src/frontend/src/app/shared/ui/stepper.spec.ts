import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MkStepper, Step } from './stepper';

@Component({
  imports: [MkStepper],
  template: `<mk-stepper [steps]="steps" [active]="active()" [linear]="linear()" ariaLabel="Import" (stepSelected)="active.set($event)" />`,
})
class Host {
  readonly steps: Step[] = [
    { key: 'upload', label: 'Upload', done: true },
    { key: 'map', label: 'Map columns', done: true },
    { key: 'validate', label: 'Check', error: true },
    { key: 'commit', label: 'Import' },
  ];
  readonly active = signal('validate');
  readonly linear = signal(false);
}

describe('MkStepper', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const el = () => fixture.nativeElement as HTMLElement;
  const steps = () => [...el().querySelectorAll<HTMLElement>('li')];

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('is a labelled ordered list with the current step marked', () => {
    expect(el().querySelector('ol')!.getAttribute('aria-label')).toBe('Import');
    expect(steps().map((s) => s.getAttribute('aria-current'))).toEqual([null, null, 'step', null]);
    expect(steps()[0].classList).toContain('done');
    expect(steps()[2].classList).toContain('error');
    expect(steps()[3].textContent).toContain('4');
  });

  it('lets finished steps be revisited with a button', () => {
    const back = steps()[0].querySelector('button')!;
    expect(steps()[3].querySelector('button')).toBeNull();
    back.click();
    fixture.detectChanges();
    expect(host.active()).toBe('upload');
    expect(steps()[0].getAttribute('aria-current')).toBe('step');
  });

  it('allows no going back when linear', () => {
    host.linear.set(true);
    fixture.detectChanges();
    expect(el().querySelector('button')).toBeNull();
  });
});
