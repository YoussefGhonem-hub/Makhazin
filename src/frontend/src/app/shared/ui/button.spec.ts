import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MkButton, MkIconButton } from './button';

@Component({
  imports: [MkButton, MkIconButton],
  template: `
    <button id="save" [mkButton]="variant()" [size]="size()" [block]="block()" [loading]="loading()" (click)="clicks.set(clicks() + 1)">Save</button>
    <a id="link" mkButton="text" href="#">Open</a>
    <button id="icon" mkIconButton [label]="label()" [pressed]="pressed()" (click)="clicks.set(clicks() + 1)">x</button>
  `,
})
class Host {
  readonly variant = signal<'filled' | 'danger' | ''>('filled');
  readonly size = signal<'md' | 'sm'>('md');
  readonly block = signal(false);
  readonly loading = signal(false);
  readonly label = signal('Delete');
  readonly pressed = signal<boolean | null>(null);
  readonly clicks = signal(0);
}

describe('MkButton and MkIconButton', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;
  const el = (id: string) => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>(`#${id}`)!;

  beforeEach(() => {
    fixture = TestBed.createComponent(Host);
    host = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('sets the variant, size and width classes', () => {
    expect(el('save').className).toBe('mk-btn mk-btn--filled');
    host.variant.set('danger');
    host.size.set('sm');
    host.block.set(true);
    fixture.detectChanges();
    expect(el('save').classList).toContain('mk-btn--danger');
    expect(el('save').classList).toContain('mk-btn--sm');
    expect(el('save').classList).toContain('mk-btn--block');
  });

  it('falls back to the text look and works on links', () => {
    host.variant.set('');
    fixture.detectChanges();
    expect(el('save').classList).toContain('mk-btn--text');
    expect(el('link').className).toBe('mk-btn mk-btn--text');
  });

  it('is busy while loading: aria-busy, aria-disabled and no clicks', () => {
    expect(el('save').hasAttribute('aria-busy')).toBe(false);
    el('save').click();
    expect(host.clicks()).toBe(1);
    host.loading.set(true);
    fixture.detectChanges();
    expect(el('save').getAttribute('aria-busy')).toBe('true');
    expect(el('save').getAttribute('aria-disabled')).toBe('true');
    expect(el('save').classList).toContain('mk-btn--loading');
    el('save').click();
    expect(host.clicks()).toBe(1);
  });

  it('gives an icon button its accessible name and a toggle state', () => {
    expect(el('icon').classList).toContain('mk-icon-btn');
    expect(el('icon').getAttribute('aria-label')).toBe('Delete');
    expect(el('icon').hasAttribute('aria-pressed')).toBe(false);
    host.pressed.set(true);
    host.label.set('Filters');
    fixture.detectChanges();
    expect(el('icon').getAttribute('aria-pressed')).toBe('true');
    expect(el('icon').getAttribute('aria-label')).toBe('Filters');
    host.pressed.set(false);
    fixture.detectChanges();
    expect(el('icon').getAttribute('aria-pressed')).toBe('false');
  });

  it('shows the icon button label as a tooltip on hover', () => {
    vi.useFakeTimers();
    try {
      el('icon').dispatchEvent(new MouseEvent('mouseenter'));
      vi.advanceTimersByTime(450);
      const tip = document.querySelector('.cdk-overlay-container [role="tooltip"]');
      expect(tip?.textContent).toBe('Delete');
      expect(el('icon').getAttribute('aria-describedby')).toBe(tip?.id);
    } finally {
      vi.useRealTimers();
    }
  });
});
