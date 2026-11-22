import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MkProgressBar, MkSpinner } from './spinner';

@Component({
  imports: [MkSpinner, MkProgressBar],
  template: `
    <mk-spinner id="quiet" />
    <mk-spinner id="loud" label="Loading" [size]="32" />
    <mk-progress-bar id="bar" label="Upload" [value]="value()" [max]="max()" />
  `,
})
class Host {
  readonly value = signal<number | null>(40);
  readonly max = signal(200);
}

describe('MkSpinner and MkProgressBar', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const el = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`#${id}`)!;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  it('hides a decorative spinner and announces a labelled one as a status', () => {
    expect(el('quiet').getAttribute('aria-hidden')).toBe('true');
    expect(el('quiet').hasAttribute('role')).toBe(false);
    expect(el('loud').getAttribute('role')).toBe('status');
    expect(el('loud').getAttribute('aria-label')).toBe('Loading');
    expect(el('loud').hasAttribute('aria-hidden')).toBe(false);
    expect(el('loud').style.getPropertyValue('--size')).toBe('32px');
  });

  it('is a progressbar with its value and range', () => {
    const bar = el('bar');
    expect(bar.getAttribute('role')).toBe('progressbar');
    expect(bar.getAttribute('aria-label')).toBe('Upload');
    expect(bar.getAttribute('aria-valuemin')).toBe('0');
    expect(bar.getAttribute('aria-valuemax')).toBe('200');
    expect(bar.getAttribute('aria-valuenow')).toBe('40');
    expect(bar.querySelector<HTMLElement>('.bar')!.style.inlineSize).toBe('20%');
  });

  it('has no value while indeterminate', () => {
    host.value.set(null);
    fixture.detectChanges();
    expect(el('bar').hasAttribute('aria-valuenow')).toBe(false);
    expect(el('bar').classList).toContain('indeterminate');
  });

  it('keeps the bar inside 0–100%', () => {
    host.value.set(500);
    fixture.detectChanges();
    expect(el('bar').querySelector<HTMLElement>('.bar')!.style.inlineSize).toBe('100%');
  });
});
