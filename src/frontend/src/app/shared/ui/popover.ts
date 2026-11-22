import { InteractivityChecker } from '@angular/cdk/a11y';
import { ConnectedPosition, OverlayRef, createFlexibleConnectedPositionStrategy, createOverlayRef, createRepositionScrollStrategy } from '@angular/cdk/overlay';
import { TemplatePortal } from '@angular/cdk/portal';
import { ChangeDetectionStrategy, Component, DestroyRef, Injector, TemplateRef, ViewContainerRef, inject, input, output, signal, viewChild } from '@angular/core';
import { Subscription } from 'rxjs';
import { ThemeService } from '../../core/theme/theme.service';
import { uniqueId } from './ids';
import { leave } from './overlay-motion';

/** Below the target, aligned to its start; above when there is no room. */
export const BELOW_START: ConnectedPosition[] = [
  { originX: 'start', originY: 'bottom', overlayX: 'start', overlayY: 'top', offsetY: 4 },
  { originX: 'end', originY: 'bottom', overlayX: 'end', overlayY: 'top', offsetY: 4 },
  { originX: 'start', originY: 'top', overlayX: 'start', overlayY: 'bottom', offsetY: -4 },
  { originX: 'end', originY: 'top', overlayX: 'end', overlayY: 'bottom', offsetY: -4 },
];

export const BELOW_END: ConnectedPosition[] = [BELOW_START[1], BELOW_START[0], BELOW_START[3], BELOW_START[2]];

/**
 * A non-modal popover (a `role="dialog"` panel next to its trigger). Focus moves into it and back
 * to the trigger when it closes; Escape, a click outside and Tab out of it close it.
 *
 * ```html
 * <button mkButton (click)="filters.toggle($event)" [attr.aria-expanded]="filters.visible()">Filters</button>
 * <mk-popover #filters [ariaLabel]="'grid.filters' | t">…</mk-popover>
 * ```
 */
@Component({
  selector: 'mk-popover',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ng-template #panel>
      <div
        class="mk-floating mk-popover"
        role="dialog"
        tabindex="-1"
        [id]="id"
        [class]="panelClass()"
        [attr.aria-label]="ariaLabel()"
        (keydown.escape)="hide(); $event.stopPropagation()"
        (focusout)="onFocusOut($event)"
      >
        <ng-content />
      </div>
    </ng-template>
  `,
})
export class MkPopover {
  private readonly injector = inject(Injector);
  private readonly viewContainer = inject(ViewContainerRef);
  private readonly theme = inject(ThemeService);
  private readonly checker = inject(InteractivityChecker);
  private readonly panel = viewChild.required<TemplateRef<unknown>>('panel');

  readonly ariaLabel = input<string | null>(null);
  readonly panelClass = input('');
  readonly position = input<'start' | 'end'>('start');
  readonly shown = output<void>();
  readonly hidden = output<void>();

  readonly visible = signal(false);
  readonly id = uniqueId('mk-popover');

  private overlay: OverlayRef | null = null;
  private target: HTMLElement | null = null;
  private outside?: Subscription;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.overlay?.dispose());
  }

  toggle(event: Event, target?: HTMLElement | null): void {
    if (this.visible()) this.hide();
    else this.show(target ?? (event.currentTarget as HTMLElement));
  }

  show(target: HTMLElement): void {
    if (this.visible()) return;
    this.target = target;
    const strategy = createFlexibleConnectedPositionStrategy(this.injector, target)
      .withPositions(this.position() === 'end' ? BELOW_END : BELOW_START)
      .withViewportMargin(8)
      .withPush(true);
    this.overlay?.dispose();
    this.overlay = createOverlayRef(this.injector, {
      positionStrategy: strategy,
      scrollStrategy: createRepositionScrollStrategy(this.injector),
      direction: this.theme.dir(),
    });
    this.overlay.attach(new TemplatePortal(this.panel(), this.viewContainer));
    this.outside = this.overlay.outsidePointerEvents().subscribe((event) => {
      if (!this.target?.contains(event.target as Node)) this.hide(false);
    });
    this.visible.set(true);
    this.shown.emit();
    target.setAttribute('aria-controls', this.id);
    const element = this.overlay.overlayElement.querySelector<HTMLElement>('.mk-popover');
    queueMicrotask(() => {
      const first = element ? [...element.querySelectorAll<HTMLElement>('*')].find((e) => this.checker.isFocusable(e) && this.checker.isTabbable(e)) : null;
      (first ?? element)?.focus({ preventScroll: true });
    });
  }

  /** Closes; `restoreFocus` puts focus back on the trigger (not after a click elsewhere). */
  hide(restoreFocus = true): void {
    if (!this.visible() || !this.overlay) return;
    const overlay = this.overlay;
    const hadFocus = overlay.overlayElement.contains(document.activeElement);
    this.visible.set(false);
    this.outside?.unsubscribe();
    leave([overlay.overlayElement.querySelector('.mk-floating')], '--mk-fast-exit', () => overlay.detach());
    if (restoreFocus && hadFocus) this.target?.focus({ preventScroll: true });
    this.hidden.emit();
  }

  /** Recomputes the position (after the content changed size). */
  reposition(): void {
    this.overlay?.updatePosition();
  }

  protected onFocusOut(event: FocusEvent): void {
    const next = event.relatedTarget as HTMLElement | null;
    // Focus going into another overlay (a select or date picker opened from this popover) stays.
    if (!next || this.overlay?.overlayElement.contains(next) || this.target?.contains(next) || next.closest?.('.cdk-overlay-container')) return;
    this.hide(false);
  }
}
