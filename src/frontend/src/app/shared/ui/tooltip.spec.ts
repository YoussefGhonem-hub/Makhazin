import { Component, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MkTooltip } from './tooltip';

@Component({
  imports: [MkTooltip],
  template: `<button id="b" aria-describedby="hint" [mkTooltip]="text()" type="button">Export</button><span id="hint">Excel or PDF</span>`,
})
class Host {
  readonly text = signal<string | null>('Export the list');
}

describe('MkTooltip', () => {
  let fixture: ComponentFixture<Host>;
  const button = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('#b')!;
  const tooltip = () => document.querySelector<HTMLElement>('.cdk-overlay-container .mk-tooltip');

  beforeEach(() => {
    vi.useFakeTimers();
    fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
    document.querySelectorAll('.cdk-overlay-container').forEach((e) => e.remove());
  });

  it('shows after the hover delay, as a role="tooltip" linked by aria-describedby', () => {
    button().dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(300);
    expect(tooltip()).toBeNull();
    vi.advanceTimersByTime(150);
    expect(tooltip()?.getAttribute('role')).toBe('tooltip');
    expect(tooltip()?.textContent).toBe('Export the list');
    // The trigger keeps its own description and adds the tooltip's.
    expect(button().getAttribute('aria-describedby')).toBe(`hint ${tooltip()!.id}`);
  });

  it('hides on pointer leave and gives back the original description', () => {
    button().dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(450);
    button().dispatchEvent(new MouseEvent('mouseleave'));
    expect(tooltip()).toBeNull();
    expect(button().getAttribute('aria-describedby')).toBe('hint');
  });

  it('hides with Escape', () => {
    button().dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(450);
    button().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(tooltip()).toBeNull();
  });

  it('does not show when the pointer leaves before the delay, or without text', () => {
    button().dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(200);
    button().dispatchEvent(new MouseEvent('mouseleave'));
    vi.advanceTimersByTime(400);
    expect(tooltip()).toBeNull();
    fixture.componentInstance.text.set(null);
    fixture.detectChanges();
    button().dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(450);
    expect(tooltip()).toBeNull();
  });

  it('shows at once on keyboard focus and hides on blur', () => {
    const matches = vi.spyOn(button(), 'matches').mockImplementation((selector: string) => selector === ':focus-visible');
    button().dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(tooltip()?.textContent).toBe('Export the list');
    button().dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    expect(tooltip()).toBeNull();
    matches.mockRestore();
  });
});
