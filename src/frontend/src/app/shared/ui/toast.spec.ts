import { LiveAnnouncer } from '@angular/cdk/a11y';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ToastHost, Toaster } from './toast';

describe('Toaster and ToastHost', () => {
  let fixture: ComponentFixture<ToastHost>;
  let toaster: Toaster;
  let announce: ReturnType<typeof vi.fn>;
  const toasts = () => [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.toast')];

  beforeEach(() => {
    vi.useFakeTimers();
    announce = vi.fn().mockResolvedValue(undefined);
    TestBed.configureTestingModule({ providers: [{ provide: LiveAnnouncer, useValue: { announce } }] });
    toaster = TestBed.inject(Toaster);
    fixture = TestBed.createComponent(ToastHost);
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    vi.useRealTimers();
  });

  it('shows a snackbar and announces it politely; errors are announced assertively', () => {
    toaster.show('Saved', { tone: 'success' });
    fixture.detectChanges();
    expect(toasts()).toHaveLength(1);
    expect(toasts()[0].textContent).toContain('Saved');
    expect(toasts()[0].getAttribute('data-tone')).toBe('success');
    expect(announce).toHaveBeenCalledWith('Saved', 'polite');
    toaster.show('Could not save', { tone: 'error' });
    expect(announce).toHaveBeenLastCalledWith('Could not save', 'assertive');
  });

  it('goes away after its time, with the exit motion first', () => {
    toaster.show('Saved', { life: 3000 });
    fixture.detectChanges();
    vi.advanceTimersByTime(3000);
    fixture.detectChanges();
    expect(toasts()[0].classList).toContain('leaving');
    vi.advanceTimersByTime(150);
    fixture.detectChanges();
    expect(toasts()).toHaveLength(0);
  });

  it('waits while hovered or focused', () => {
    toaster.show('Saved', { life: 2000 });
    fixture.detectChanges();
    vi.advanceTimersByTime(1500);
    toasts()[0].dispatchEvent(new MouseEvent('mouseenter'));
    vi.advanceTimersByTime(5000);
    fixture.detectChanges();
    expect(toasts()[0].classList).not.toContain('leaving');
    toasts()[0].dispatchEvent(new MouseEvent('mouseleave'));
    vi.advanceTimersByTime(1000);
    fixture.detectChanges();
    expect(toasts()[0].classList).toContain('leaving');
  });

  it('runs its action and closes with the close button (a labelled button)', () => {
    const run = vi.fn();
    toaster.show('Deleted', { action: { label: 'Undo', run }, life: 0 });
    fixture.detectChanges();
    toasts()[0].querySelector<HTMLButtonElement>('.action')!.click();
    expect(run).toHaveBeenCalled();
    toaster.show('Again', { life: 0 });
    fixture.detectChanges();
    const close = toasts().at(-1)!.querySelector<HTMLButtonElement>('.close')!;
    expect(close.getAttribute('aria-label')).toBe('common.close');
    close.click();
    vi.advanceTimersByTime(150);
    fixture.detectChanges();
    expect(toasts().filter((t) => !t.classList.contains('leaving'))).toHaveLength(0);
  });

  it('keeps at most three on screen', () => {
    for (const text of ['1', '2', '3', '4']) toaster.show(text, { life: 0 });
    vi.advanceTimersByTime(150);
    fixture.detectChanges();
    expect(toasts().map((t) => t.querySelector('.text')!.textContent)).toEqual(['2', '3', '4']);
  });
});
