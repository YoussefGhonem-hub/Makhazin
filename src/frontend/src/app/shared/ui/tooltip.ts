import { createFlexibleConnectedPositionStrategy, createOverlayRef, OverlayRef } from '@angular/cdk/overlay';
import { DomPortal } from '@angular/cdk/portal';
import { DestroyRef, Directive, ElementRef, Injector, inject, input } from '@angular/core';
import { ThemeService } from '../../core/theme/theme.service';
import { uniqueId } from './ids';

/** Matches --mk-tooltip-delay (desktop): a tooltip shows after 400 ms of hover. */
const SHOW_DELAY_MS = 400;

/**
 * A tooltip (DESIGN §5: inverse surface, 12px text, 10px radius / 6px desktop). It shows on hover
 * after 400 ms and at once on keyboard focus, hides on Escape, blur and pointer leave, and is
 * linked with `aria-describedby` (the trigger keeps its own accessible name).
 *
 * ```html
 * <button mkTooltip="Export" …>
 * ```
 */
@Directive({
  selector: '[mkTooltip]',
  host: {
    '(mouseenter)': 'schedule()',
    '(mouseleave)': 'hide()',
    '(focusin)': 'onFocus($event)',
    '(focusout)': 'hide()',
    '(keydown.escape)': 'hide()',
    '(pointerdown)': 'hide()',
  },
})
export class MkTooltip {
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly theme = inject(ThemeService);

  readonly mkTooltip = input<string | null | undefined>('');
  readonly tooltipPosition = input<'above' | 'below'>('below');

  private overlay: OverlayRef | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly id = uniqueId('mk-tooltip');

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      clearTimeout(this.timer);
      this.overlay?.dispose();
    });
  }

  protected schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.show(), SHOW_DELAY_MS);
  }

  protected onFocus(event: FocusEvent): void {
    // Keyboard focus only (a click focuses too, and a tooltip under the pointer is noise).
    if ((event.target as HTMLElement).matches?.(':focus-visible')) this.show();
  }

  show(): void {
    const text = this.mkTooltip();
    if (!text || this.overlay?.hasAttached()) return;
    const below = this.tooltipPosition() === 'below';
    const strategy = createFlexibleConnectedPositionStrategy(this.injector, this.host)
      .withPositions([
        { originX: 'center', originY: below ? 'bottom' : 'top', overlayX: 'center', overlayY: below ? 'top' : 'bottom', offsetY: below ? 6 : -6 },
        { originX: 'center', originY: below ? 'top' : 'bottom', overlayX: 'center', overlayY: below ? 'bottom' : 'top', offsetY: below ? -6 : 6 },
      ])
      .withViewportMargin(8);
    this.overlay ??= createOverlayRef(this.injector, { positionStrategy: strategy, direction: this.theme.dir(), panelClass: 'mk-tooltip-pane' });
    this.overlay.updatePositionStrategy(strategy);
    const element = document.createElement('div');
    element.className = 'mk-tooltip';
    element.id = this.id;
    element.setAttribute('role', 'tooltip');
    element.textContent = text;
    // A DOM portal moves a node that has a parent (and puts it back there on detach).
    document.createElement('div').appendChild(element);
    this.overlay.attach(new DomPortal(element));
    this.overlay.updatePosition();
    this.host.setAttribute('aria-describedby', [this.host.getAttribute('aria-describedby'), this.id].filter(Boolean).join(' '));
  }

  hide(): void {
    clearTimeout(this.timer);
    if (!this.overlay) return;
    if (this.overlay.hasAttached()) this.overlay.detach();
    const described = (this.host.getAttribute('aria-describedby') ?? '').split(' ').filter((t) => t && t !== this.id);
    if (described.length) this.host.setAttribute('aria-describedby', described.join(' '));
    else this.host.removeAttribute('aria-describedby');
  }
}
